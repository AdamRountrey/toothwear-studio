/* Frictionless, small-strain contact of two elastic half-spaces.
 * Uniform square cells carry constant pressure, collocated at cell centres.
 * E* satisfies 1/E*=(1-nu1^2)/E1+(1-nu2^2)/E2.
 * C_ij = integral(cell_j,1/r)/(pi E* area) maps force N to displacement mm.
 * Exact rectangle integration includes the finite self term; no softened
 * point kernel or Gaussian spreading is used. Coordinates are a common
 * tangent plane, not independent anatomical surface springs.
 *
 * Solve min .5 f'C f + gap'f, f>=0, sum f=load. Active-set conjugate gradients
 * use the zero-sum tangent space. An active force reaching zero restarts the
 * solve; inactive contacts enter only when they violate complementarity.
 * This is a half-space approximation, not a layered/enamel fracture model.
 * Fixed-load contact CG reference: Polonsky & Keer (1999),
 * doi:10.1016/S0043-1648(99)00113-1. This bounded active-set implementation
 * uses a dense operator rather than the paper's multilevel summation method.
 */
#ifndef ELASTIC_CONTACT_PATCH_H
#define ELASTIC_CONTACT_PATCH_H
extern double asinh(double);
static double ecAbs(double a){return a<0?-a:a;}
static double ecMax(double a,double b){return a>b?a:b;}
static double ecMin(double a,double b){return a<b?a:b;}
static double ecPrimitive(double x,double y){
    return (x==0?0:x*asinh(y/ecAbs(x)))+(y==0?0:y*asinh(x/ecAbs(y)));
}
static double ecSquareIntegral(double x,double y,double half){
    return ecPrimitive(x+half,y+half)-ecPrimitive(x-half,y+half)
        -ecPrimitive(x+half,y-half)+ecPrimitive(x-half,y-half);
}
/* ix/iz are exact grid indices, cache is initially all zero. */
void elasticInfluence(int n,const int* ix,const int* iz,double spacing,double modulus,
        int cacheWidth,double* cache,double* matrix){
    const double factor=1/(3.14159265358979323846*modulus*spacing*spacing);
    for(int i=0;i<n;i++)for(int j=0;j<=i;j++){
        const int dx=ix[i]>ix[j]?ix[i]-ix[j]:ix[j]-ix[i];
        const int dz=iz[i]>iz[j]?iz[i]-iz[j]:iz[j]-iz[i];
        const int k=dx+cacheWidth*dz;
        double value=cache[k];
        if(value==0){value=ecSquareIntegral(dx*spacing,dz*spacing,spacing*.5)*factor;cache[k]=value;}
        matrix[i*n+j]=matrix[j*n+i]=value;
    }
}
static void ecMultiply(int n,const double* matrix,const double* x,double* y){
    for(int i=0;i<n;i++){
        double v=0;for(int j=0;j<n;j++)v+=matrix[i*n+j]*x[j];y[i]=v;
    }
}

/* work has 5*n doubles; output has 10 doubles.
 * output: approach, force residual, KKT residual mm, iterations, converged,
 * active count, strain energy Nmm, min clearance, max force, load sum.
 */
void elasticSolve(int n,const double* matrix,const double* gaps,double load,
        double tolerance,int maxIterations,double* forces,double* displacement,
        double* work,double* output){
    double* gradient=work,*residual=work+n,*direction=work+2*n,*product=work+3*n,*active=work+4*n;
    for(int k=0;k<10;k++)output[k]=0;
    if(n<1||!(load>0)||!(tolerance>0)||maxIterations<1)return;
    int first=0;for(int i=1;i<n;i++)if(gaps[i]<gaps[first])first=i;
    for(int i=0;i<n;i++){forces[i]=0;active[i]=0;direction[i]=0;}
    forces[first]=load;active[first]=1;
    int iteration=0,converged=0;
    double approach=0,kkt=__builtin_inf();
    const double forceTiny=1e-13*load;
    while(iteration<maxIterations){
        ecMultiply(n,matrix,forces,displacement);
        int count=0;double mean=0;
        for(int i=0;i<n;i++){
            gradient[i]=gaps[i]+displacement[i];
            if(active[i]){mean+=gradient[i];count++;}
        }
        mean/=count;
        double maxActive=0,minInactive=__builtin_inf();int enter=-1;
        for(int i=0;i<n;i++)if(active[i])maxActive=ecMax(maxActive,ecAbs(gradient[i]-mean));
        else if(gradient[i]<minInactive){minInactive=gradient[i];enter=i;}
        kkt=ecMax(maxActive,ecMax(0,mean-minInactive));approach=mean;
        if(kkt<=tolerance){converged=1;break;}
        if(maxActive<=tolerance&&enter>=0&&minInactive<mean-tolerance){
            // Enter all violated cells at once. The following bound-constrained
            // solve decides which survive; this avoids one-cell growth passes.
            for(int i=0;i<n;i++)if(!active[i]&&gradient[i]<mean-tolerance)active[i]=1;
        }
        count=0;mean=0;
        for(int i=0;i<n;i++)if(active[i]){mean+=gradient[i];count++;}
        mean/=count;
        double rr=0;
        for(int i=0;i<n;i++){
            residual[i]=active[i]?mean-gradient[i]:0;direction[i]=residual[i];rr+=residual[i]*residual[i];
        }
        if(!(rr>0))break;
        // Restricted equality solve. Positivity is enforced during every
        // step, never by clipping an already accepted tensile solution.
        for(int inner=0;inner<count&&iteration<maxIterations;inner++){
            iteration++;
            ecMultiply(n,matrix,direction,product);
            double productMean=0;for(int i=0;i<n;i++)if(active[i])productMean+=product[i];
            productMean/=count;
            double curvature=0;
            for(int i=0;i<n;i++){product[i]=active[i]?product[i]-productMean:0;curvature+=direction[i]*product[i];}
            if(!(curvature>0))break;
            double alpha=rr/curvature,bound=__builtin_inf();int hit=-1;
            for(int i=0;i<n;i++)if(active[i]&&direction[i]<0){
                const double candidate=-forces[i]/direction[i];
                if(candidate<bound){bound=candidate;hit=i;}
            }
            const int bounded=bound<alpha;
            alpha=ecMin(alpha,bound);
            double nextRr=0,maxR=0;
            for(int i=0;i<n;i++){
                forces[i]+=alpha*direction[i];
                if(forces[i]<0&&forces[i]>-forceTiny)forces[i]=0;
                residual[i]-=alpha*product[i];nextRr+=residual[i]*residual[i];maxR=ecMax(maxR,ecAbs(residual[i]));
            }
            if(bounded){
                forces[hit]=0;active[hit]=0;
                // Roundoff-close zero forces with outward directions share
                // the same bound and must leave together to avoid zero steps.
                for(int i=0;i<n;i++)if(active[i]&&forces[i]<=forceTiny&&direction[i]<0){forces[i]=0;active[i]=0;}
                break;
            }
            if(maxR<=tolerance)break;
            const double beta=nextRr/rr;rr=nextRr;
            for(int i=0;i<n;i++)direction[i]=active[i]?residual[i]+beta*direction[i]:0;
        }
        // Restore only floating-point equality drift, distributed over the
        // loaded cells. This is not a physical compliance or load redistribution.
        double sum=0;for(int i=0;i<n;i++)sum+=forces[i];
        if(sum>0){const double scale=load/sum;for(int i=0;i<n;i++)forces[i]*=scale;}
    }
    ecMultiply(n,matrix,forces,displacement);
    double sum=0,energy=0,weighted=0,maxForce=0;int count=0;
    for(int i=0;i<n;i++){
        sum+=forces[i];energy+=.5*forces[i]*displacement[i];weighted+=forces[i]*(gaps[i]+displacement[i]);
        if(forces[i]>forceTiny)count++;maxForce=ecMax(maxForce,forces[i]);
    }
    approach=weighted/load;kkt=0;double minimum=__builtin_inf();
    for(int i=0;i<n;i++){
        const double clearance=gaps[i]+displacement[i]-approach;minimum=ecMin(minimum,clearance);
        kkt=ecMax(kkt,forces[i]>forceTiny?ecAbs(clearance):ecMax(0,-clearance));
    }
    output[0]=approach;output[1]=sum-load;output[2]=kkt;output[3]=iteration;
    output[4]=converged&&kkt<=2*tolerance;output[5]=count;output[6]=energy;
    output[7]=minimum;output[8]=maxForce;output[9]=sum;
}
#endif
