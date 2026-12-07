/* Effective local contact release, not resolved material displacement.
 * A common damage multiplier scales both balanced food half-springs and their
 * shear stiffness. The undamaged internal partition therefore still solves
 * the same generalized force balance. Food stiffness is physical E/t: no
 * anatomical tooth support or numerical tooth penalty is included here.
 *
 * The bounded path quadrature uses the discrete product identity
 * d(c U0) = mean(c) dU0 + mean(U0) dc. The damage term is independently
 * calculated as -mean(U0) dc >= 0, never assigned from a balance residual.
 * Constitutive step convergence remains necessary; normal and shear work are
 * weighted by mean(c) over each small strain interval. */
#ifndef EFFECTIVE_FOOD_LOCAL_H
#define EFFECTIVE_FOOD_LOCAL_H
#include "effectiveFoodEnvelope.h"
static LocalResult effectiveLocalSolve(double depth,LocalState old,double oldEU,double oldEL,
        double oldMaximum,double thickness,double E,double peak,double workDensity,
        double shearU,double shearL,double cu,double cl,double mu,double* damageWork,double* peakReaction,double* separationWork){
    LocalResult total={0};total.state=old;total.eU=oldEU;total.eL=oldEL;total.converged=1;
    *damageWork=0;
    *peakReaction=0;
    *separationWork=0;
    const double oldDepth=old.xU+old.xL,k=2*E/thickness;
    const double peakDepth=peak*thickness/E,releaseDepth=2*thickness*workDensity/peak;
    const double oldCoverage=1-effectiveDamage(oldMaximum,thickness,E,peak,workDensity);
    if(oldCoverage<=0)return total;
    const double oldXU=localPositive(old.xU),oldXL=localPositive(old.xL);
    const double oldEnergy=.5*(k*(oldXU*oldXU+oldXL*oldXL)+shearU*oldEU*oldEU+shearL*oldEL*oldEL);
    total.oldStoredEnergy=oldCoverage*oldEnergy;
    double oldBaseReaction=k*oldXL+__builtin_sqrt(localMax(0,1-cl*cl))*shearL*oldEL;
    *peakReaction=oldCoverage*oldBaseReaction;
    double position=oldDepth,coverage=oldCoverage,maximum=oldMaximum;
    const double destination=localMin(localPositive(depth),releaseDepth);
    // At most 102 subintervals traverse the full finite contact stroke.
    for(int iteration=0;iteration<128;iteration++){
        const double travel=destination-position;
        double next=destination;
        if(localAbs(travel)>thickness*.01)next=position+(travel>0?1:-1)*thickness*.01;
        if(position<peakDepth&&next>peakDepth)next=peakDepth;
        const LocalResult base=localSolve(next,total.state,total.eU,total.eL,k,k,0,0,
            shearU,shearL,cu,cl,thickness,1e100,0,0,.01,mu);
        if(!base.converged){total.converged=0;return total;}
        maximum=localMax(maximum,next);
        const double nextCoverage=1-effectiveDamage(maximum,thickness,E,peak,workDensity);
        const double meanCoverage=.5*(coverage+nextCoverage);
        // Normal/shear undamaged reactions are monotone on each affine
        // loading segment. Using the greater coverage and reaction bounds the
        // intermediate damaged load, including a step spanning the force peak.
        *peakReaction=localMax(*peakReaction,localMax(coverage,nextCoverage)*localMax(oldBaseReaction,base.reaction));
        *damageWork+=.5*(base.oldStoredEnergy+base.storedEnergy)*(coverage-nextCoverage);
        total.work+=meanCoverage*base.work;
        total.frictionDissipation+=meanCoverage*base.frictionDissipation;
        total.doseU+=meanCoverage*base.doseU;total.doseL+=meanCoverage*base.doseL;
        total.slipU+=base.slipU;total.slipL+=base.slipL;
        total.state=base.state;total.eU=base.eU;total.eL=base.eL;
        total.pressureU=nextCoverage*base.pressureU;total.pressureL=nextCoverage*base.pressureL;
        total.shearU=nextCoverage*base.shearU;total.shearL=nextCoverage*base.shearL;
        total.reaction=nextCoverage*base.reaction;
        total.storedEnergy=nextCoverage*base.storedEnergy;
        total.equilibriumResidual=nextCoverage*base.equilibriumResidual;
        total.fallback+=base.fallback;
        coverage=nextCoverage;position=next;oldBaseReaction=base.reaction;
        if(localAbs(position-destination)<1e-12*localMax(1,thickness)){
            // A local, unconnected effective patch has no lateral anchor once
            // its natural thickness fits the open gap. The confined solver can
            // otherwise retain an artificial steep-face self-lock at D=0.
            // Off-contact relaxation consumes the remaining stored energy;
            // it creates neither jaw work nor surface sliding/abrasion.
            if(depth<=0){
                *separationWork=total.storedEnergy;
                total.storedEnergy=0;total.state=(LocalState){0};total.eU=0;total.eL=0;
                total.pressureU=0;total.pressureL=0;total.shearU=0;total.shearL=0;
                total.reaction=0;total.equilibriumResidual=0;
            }
            return total;
        }
    }
    total.converged=0;return total;
}
#endif
